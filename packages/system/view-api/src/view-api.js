// plan: K7a read-only View API. It composes DTOs from graph/governance/feature switches only;
// it never writes GAM or any structured store and never returns skill bodies.
import { createHash } from 'node:crypto';
import { ruleConfirmationDigest, readRuleActivationConfirmation, deriveRuleRecallTier, RULE_RECALL_TIER_LABELS, resolveTypeVisual } from 'engram-contracts';
import { buildExperienceMetricsView, buildExperienceObservationView } from './experience-metrics.js';
import { buildHomeView } from './home-view.js';

export class ViewApiError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'ViewApiError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const TYPE_LABEL = new Map([['memory.fact', 'memory'], ['experience.lesson', 'experience'], ['skill.entry', 'skill'], ['rule.directive', 'rule']]);
// Shape truth table lives in engram-contracts type-visual; unknown type ids use the 'flat' sentinel.
const shapeOf = (typeId) => resolveTypeVisual(typeId).geometry;
const PENDING_STATES = new Map([['memory.fact', ['candidate']], ['experience.lesson', ['candidate', 'verified']], ['skill.entry', ['draft']], ['rule.directive', ['draft']]]);
const INBOX_ACTIONS = new Map([
  ['memory.fact|candidate', ['promote', 'reject', 'retire']],
  ['experience.lesson|candidate', ['verify', 'retire']],
  ['experience.lesson|verified', ['activate', 'retire']],
  // Skill drafts are reviewed only in the skill studio; the inbox never exposes skill commands.
  ['rule.directive|draft', ['activate', 'retire']],
]);
const KNOWLEDGE_DETAIL_FIELDS = new Map([
  ['memory.fact', ['text', 'title', 'theme', 'tags', 'scope', 'kind', 'confidence']],
  ['experience.lesson', ['text', 'title', 'theme', 'conditions', 'tags', 'scope', 'confidence']],
  ['skill.entry', ['name', 'description', 'whenToUse', 'tags', 'disableModelInvocation', 'userInvocable', 'revHash', 'files']],
  ['rule.directive', ['text', 'title', 'scope', 'environment', 'validFrom', 'validUntil', 'conditional', 'recall', 'proposedRecall']],
]);
const SKILL_ACTIONS = new Map([['draft', ['activate', 'revise', 'retire']], ['active', ['deprecate', 'retire', 'revise']], ['deprecated', ['retire', 'revise']], ['retired', ['restore']]]);
const RULE_STATES = ['draft', 'active', 'superseded', 'retired'];
const RULE_STATE_RANK = new Map(RULE_STATES.map((state, index) => [state, index]));
const RULE_ACTIONS = new Map([['draft', ['activate', 'retire']], ['active', ['retire']]]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function increment(object, key) {
  const current = Object.prototype.hasOwnProperty.call(object, key) ? object[key] : 0;
  Object.defineProperty(object, key, { value: current + 1, enumerable: true, writable: true, configurable: true });
}
function themeOf(node) { return typeof node.data?.theme === 'string' && node.data.theme.trim().length > 0 ? node.data.theme : null; }
function themeIdFor(theme) { return 'theme-' + createHash('sha256').update(JSON.stringify(theme)).digest('hex').slice(0, 12); }
function themeBucketKey(theme) {
  if (theme === null) return '__uncategorized__';
  // Keep the null bucket key stable while escaping actual themes in its reserved namespace.
  return theme === '__uncategorized__' || theme.startsWith('theme:') ? 'theme:' + theme : theme;
}
function titleOf(node) {
  const d = node.data ?? {};
  if (node.typeId === 'skill.entry' && text(d.name)) return d.name;
  if (text(d.title)) return d.title;
  if (text(d.text)) { const line = d.text.split(/\r?\n/)[0].trim(); return line.length > 80 ? line.slice(0, 80) + '…' : line; }
  if (text(d.name)) return d.name;
  return node.id;
}
function skillFileRole(filePath) {
  if (filePath === 'SKILL.md') return 'document';
  if (typeof filePath === 'string' && filePath.startsWith('scripts/')) return 'script';
  if (typeof filePath === 'string' && filePath.startsWith('references/')) return 'reference';
  return 'other';
}
function skillFilesOf(node) {
  return Array.isArray(node.data?.files) ? node.data.files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size, role: skillFileRole(f.path) })) : [];
}
function excerptOf(value, max = 240) {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max) + '…' : value;
}
function sortByUpdated(nodes) { return [...nodes].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); }
function validateOptions(options, allowed) {
  if (options === undefined) return {};
  if (!isPlainObject(options)) throw new ViewApiError('VIEW_INVALID', 'options must be an object');
  const c = { ...options };
  for (const key of Object.keys(c)) if (!allowed.includes(key)) throw new ViewApiError('VIEW_INVALID', 'unknown option: ' + key);
  return c;
}
function limitOf(options, fallback, max) {
  if (options.limit === undefined) return fallback;
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > max) throw new ViewApiError('VIEW_INVALID', 'limit must be an integer 1..' + max);
  return options.limit;
}
const STALE_DRAFT_DAYS_DEFAULT = 30;
const STALE_DRAFT_DAYS_MAX = 3650;
function staleDaysOf(options) {
  if (options.staleDays === undefined) return STALE_DRAFT_DAYS_DEFAULT;
  if (!Number.isSafeInteger(options.staleDays) || options.staleDays < 1 || options.staleDays > STALE_DRAFT_DAYS_MAX) throw new ViewApiError('VIEW_INVALID', 'staleDays must be an integer 1..' + STALE_DRAFT_DAYS_MAX);
  return options.staleDays;
}
function skillAgeOf(node, thresholdDays, now) {
  const none = { ageDays: null, staleAdvice: null };
  if (node.state !== 'draft') return none;
  const parsed = typeof node.updatedAt === 'string' ? Date.parse(node.updatedAt) : NaN;
  if (!Number.isFinite(parsed) || !Number.isFinite(now)) return none;
  const ageDays = Math.floor(Math.max(0, now - parsed) / 86400000);
  const staleAdvice = ageDays >= thresholdDays ? { action: 'retire', reason: 'draft-stale', thresholdDays, ageDays } : null;
  return { ageDays, staleAdvice };
}

export class ViewApi {
  #graph; #governance; #switches; #now; #experiencePack; #experienceTelemetry; #backgroundJobs;
  constructor({ graph, governance, switches, now = Date.now, experiencePack = undefined, experienceTelemetry = undefined, backgroundJobs = undefined }) {
    if (!graph || typeof graph.listNodes !== 'function' || typeof graph.listEdges !== 'function' || typeof graph.listOutbox !== 'function') throw new ViewApiError('VIEW_INVALID', 'ViewApi needs gamGraph');
    if (!governance || typeof governance.listRuns !== 'function') throw new ViewApiError('VIEW_INVALID', 'ViewApi needs governance');
    if (!switches || typeof switches.snapshot !== 'function') throw new ViewApiError('VIEW_INVALID', 'ViewApi needs featureSwitches');
    if (typeof now !== 'function') throw new ViewApiError('VIEW_INVALID', 'now must be a function');
    this.#graph = graph; this.#governance = governance; this.#switches = switches; this.#now = now;
    this.#experiencePack = experiencePack ?? null; this.#experienceTelemetry = experienceTelemetry ?? null;
    this.#backgroundJobs = backgroundJobs ?? null;
    Object.defineProperties(this, {
      experienceMetrics: { value: (options = undefined) => this.#experienceMetrics(options), enumerable: false, writable: false, configurable: false },
      experienceObservations: { value: (options = undefined) => this.#experienceObservations(options), enumerable: false, writable: false, configurable: false },
    });
  }
  #stamp() { return new Date(this.#now()).toISOString(); }
  #nodes() { return this.#graph.listNodes({}); }
  #baseNode(node) {
    const theme = themeOf(node);
    return { id: node.id, typeId: node.typeId, schemaVersion: node.schemaVersion, state: node.state, revision: node.revision, title: titleOf(node), theme, themeId: themeIdFor(theme), shape: shapeOf(node.typeId), updatedAt: node.updatedAt };
  }

  overview(options = {}) {
    validateOptions(options, []);
    const nodes = this.#nodes();
    const byType = {}; const byState = {}; const byTheme = {};
    for (const node of nodes) {
      increment(byType, node.typeId);
      increment(byState, node.state);
      const theme = themeOf(node);
      increment(byTheme, themeBucketKey(theme));
    }
    return { generatedAt: this.#stamp(), totalNodes: nodes.length, byType, byState, byTheme, totalEdges: this.#graph.listEdges({}).length, totalOutbox: this.#graph.listOutbox({}).length };
  }

  starMap(options = {}) {
    validateOptions(options, []);
    const nodes = this.#nodes();
    const themes = new Map();
    const dtoNodes = [];
    for (const node of nodes) {
      const base = this.#baseNode(node);
      dtoNodes.push(base);
      if (!themes.has(base.themeId)) themes.set(base.themeId, { id: base.themeId, theme: base.theme, label: base.theme ?? 'Uncategorized', shape: resolveTypeVisual('theme').geometry, count: 0 });
      themes.get(base.themeId).count += 1;
    }
    const edges = this.#graph.listEdges({}).map((edge) => ({ id: edge.id, fromId: edge.fromId, toId: edge.toId, relation: edge.relation }));
    return { generatedAt: this.#stamp(), root: { id: 'engram-root', title: 'Engram', shape: resolveTypeVisual('root').geometry }, themes: [...themes.values()].sort((a, b) => a.label.localeCompare(b.label)), nodes: dtoNodes, edges };
  }

  knowledgeTree(options = {}) {
    const c = validateOptions(options, ['nodeId']);
    if (c.nodeId !== undefined && !text(c.nodeId)) throw new ViewApiError('VIEW_INVALID', 'nodeId must be a non-empty string');
    const nodes = this.#nodes(); const groups = new Map();
    for (const node of nodes) {
      const base = this.#baseNode(node);
      if (!groups.has(base.themeId)) groups.set(base.themeId, { themeId: base.themeId, theme: base.theme, label: base.theme ?? 'Uncategorized', count: 0, children: new Map() });
      const group = groups.get(base.themeId); group.count += 1;
      const typeKey = base.typeId;
      if (!group.children.has(typeKey)) group.children.set(typeKey, { typeId: typeKey, label: TYPE_LABEL.get(typeKey) ?? typeKey, shape: shapeOf(typeKey), count: 0, nodes: [] });
      const child = group.children.get(typeKey); child.count += 1;
      child.nodes.push({ id: base.id, title: base.title, state: base.state, revision: base.revision });
    }
    const themes = [...groups.values()].map((group) => ({ themeId: group.themeId, theme: group.theme, label: group.label, count: group.count, children: [...group.children.values()].sort((a, b) => a.typeId.localeCompare(b.typeId)) })).sort((a, b) => a.label.localeCompare(b.label));
    const edges = this.#graph.listEdges({}).map((edge) => ({ id: edge.id, fromId: edge.fromId, toId: edge.toId, relation: edge.relation }));
    const out = { generatedAt: this.#stamp(), totalThemes: themes.length, totalNodes: nodes.length, totalEdges: edges.length, themes, edges };
    if (c.nodeId !== undefined) {
      const node = nodes.find((entry) => entry.id === c.nodeId);
      if (!node) throw new ViewApiError('VIEW_NOT_FOUND', 'knowledge node not found: ' + c.nodeId);
      const base = this.#baseNode(node);
      const peers = new Map(nodes.map((entry) => [entry.id, { id: entry.id, title: titleOf(entry), typeId: entry.typeId, state: entry.state }]));
      const relations = [];
      for (const edge of edges) {
        if (edge.fromId === node.id) relations.push({ id: edge.id, relation: edge.relation, direction: 'outgoing', peer: peers.get(edge.toId) ?? { id: edge.toId, title: edge.toId, typeId: null, state: null } });
        if (edge.toId === node.id) relations.push({ id: edge.id, relation: edge.relation, direction: 'incoming', peer: peers.get(edge.fromId) ?? { id: edge.fromId, title: edge.fromId, typeId: null, state: null } });
      }
      const fields = KNOWLEDGE_DETAIL_FIELDS.get(node.typeId) ?? [];
      const data = {}; for (const field of fields) if (node.data && Object.prototype.hasOwnProperty.call(node.data, field)) data[field] = JSON.parse(JSON.stringify(node.data[field]));
      const detail = { id: base.id, typeId: base.typeId, schemaVersion: base.schemaVersion, state: base.state, revision: base.revision, title: base.title, theme: base.theme, themeId: base.themeId, shape: base.shape, updatedAt: base.updatedAt, data, relations };
      if (node.typeId === 'rule.directive') {
        // Derived read-only from the confirmed recall condition only; proposedRecall never grants a tier.
        detail.recallTier = data.recall && Array.isArray(data.recall.positions) ? deriveRuleRecallTier(data.recall.positions) : null;
      }
      out.detail = detail;
    }
    return out;
  }

  inbox(options = {}) {
    const c = validateOptions(options, ['limit', 'ruleState', 'ruleLimit']); const limit = limitOf(c, 100, 500);
    if (c.ruleState !== undefined && !RULE_STATES.includes(c.ruleState)) throw new ViewApiError('VIEW_INVALID', 'ruleState must be draft, active, superseded or retired');
    let ruleLimit = 200;
    if (c.ruleLimit !== undefined) {
      if (!Number.isSafeInteger(c.ruleLimit) || c.ruleLimit < 1 || c.ruleLimit > 500) throw new ViewApiError('VIEW_INVALID', 'ruleLimit must be an integer 1..500');
      ruleLimit = c.ruleLimit;
    }
    const items = []; const nodes = this.#nodes();
    for (const node of nodes) {
      const states = PENDING_STATES.get(node.typeId);
      if (!states || !states.includes(node.state)) continue;
      const base = this.#baseNode(node);
      items.push({ id: base.id, typeId: base.typeId, state: base.state, revision: base.revision, title: base.title, theme: base.theme, themeId: base.themeId, excerpt: excerptOf(node.data?.text ?? node.data?.description ?? ''), updatedAt: base.updatedAt, actions: [...(INBOX_ACTIONS.get(base.typeId + '|' + base.state) ?? [])] });
    }
    const sorted = sortByUpdated(items);
    const evidence = typeof this.#governance.listEvidence === 'function' ? this.#governance.listEvidence({}) : [];
    const feedback = typeof this.#governance.listFeedback === 'function' ? this.#governance.listFeedback({}) : [];
    const evidenceByNode = new Map(); const feedbackByNode = new Map(); const lastOutcomes = new Map();
    for (const row of evidence) { if (!evidenceByNode.has(row.nodeId)) evidenceByNode.set(row.nodeId, []); evidenceByNode.get(row.nodeId).push(row); }
    for (const row of feedback) { if (!feedbackByNode.has(row.nodeId)) feedbackByNode.set(row.nodeId, []); feedbackByNode.get(row.nodeId).push(row); lastOutcomes.set(row.nodeId, row.outcome); }
    const experiences = nodes.filter((node) => node.typeId === 'experience.lesson' && node.schemaVersion === 1).map((node) => {
      const base = this.#baseNode(node);
      const evidenceRows = (evidenceByNode.get(base.id) ?? []).map((row) => ({ id: row.id, sourceId: row.sourceId, stance: row.stance, excerpt: row.excerpt ?? null, independenceKey: row.independenceKey ?? null, actor: row.actor ?? null, createdAt: row.createdAt }));
      const feedbackRows = (feedbackByNode.get(base.id) ?? []).map((row) => ({ id: row.id, outcome: row.outcome, note: row.note ?? null, actor: row.actor ?? null, createdAt: row.createdAt }));
      return { id: base.id, state: base.state, revision: base.revision, title: base.title, theme: base.theme, themeId: base.themeId, excerpt: excerptOf(node.data?.text ?? node.data?.description ?? ''), updatedAt: base.updatedAt, evidenceCount: evidenceRows.length, feedbackCount: feedbackRows.length, lastOutcome: lastOutcomes.get(base.id) ?? null, evidence: evidenceRows, feedback: feedbackRows };
    });
    const orderedExperiences = sortByUpdated(experiences);
    const rawSources = typeof this.#governance.listSources === 'function' ? this.#governance.listSources({}) : [];
    // Deterministic source order equivalent to ORDER BY created_at, id: never rely on provider row order,
    // and break equal-timestamp ties by the unique source id so the same rows always project identically.
    const compareSource = (a, b) => {
      const at = String(a.createdAt ?? ''); const bt = String(b.createdAt ?? '');
      if (at !== bt) return at < bt ? -1 : 1;
      const ai = String(a.id ?? ''); const bi = String(b.id ?? '');
      return ai < bi ? -1 : ai > bi ? 1 : 0;
    };
    const sources = [...rawSources].sort(compareSource).map((source) => ({ id: source.id, kind: source.kind, uri: source.uri ?? null, title: source.title ?? null, createdAt: source.createdAt }));
    const ruleCounts = { draft: 0, active: 0, superseded: 0, retired: 0 };
    const ruleNodes = nodes.filter((node) => node.typeId === 'rule.directive');
    for (const node of ruleNodes) if (Object.prototype.hasOwnProperty.call(ruleCounts, node.state)) ruleCounts[node.state] += 1;
    let reviewsByNode = new Map();
    if (typeof this.#governance.listReviews === 'function') {
      try {
        for (const review of this.#governance.listReviews({})) {
          if (!reviewsByNode.has(review.nodeId)) reviewsByNode.set(review.nodeId, []);
          reviewsByNode.get(review.nodeId).push(review);
        }
      } catch { reviewsByNode = new Map(); }
    }
    const ruleById = new Map(ruleNodes.map((node) => [node.id, node]));
    const ruleEdges = this.#graph.listEdges({});
    const terminalPeer = (id) => { const peer = ruleById.get(id); return !peer || ['retired', 'superseded', 'rejected', 'expired'].includes(peer.state); };
    const revisionCache = new Map();
    const firstRevision = (node) => {
      if (!revisionCache.has(node.id)) {
        let rows = [];
        try { if (typeof this.#graph.listRevisions === 'function') rows = this.#graph.listRevisions(node.id); } catch { rows = []; }
        rows = Array.isArray(rows) ? rows : [];
        revisionCache.set(node.id, [...rows].sort((a, b) => Number(a.revision) - Number(b.revision))[0] ?? null);
      }
      return revisionCache.get(node.id);
    };
    const ruleRows = ruleNodes.map((node) => {
      const d = node.data ?? {};
      const textValue = typeof d.text === 'string' ? d.text : '';
      const titleValue = typeof d.title === 'string' ? d.title : titleOf(node);
      const nullable = (value) => typeof value === 'string' ? value : null;
      const cloneOrNull = (value) => value === undefined ? null : JSON.parse(JSON.stringify(value));
      const state = node.state;
      const confirmationDigest = ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data });
      let confirmation = null;
      if (state === 'active') {
        for (const review of reviewsByNode.get(node.id) ?? []) {
          if (!review || review.nodeId !== node.id || review.decision !== 'approve' || !text(review.reviewer)) continue;
          if (typeof review.createdAt !== 'string' || review.createdAt.trim().length === 0 || Number.isNaN(Date.parse(review.createdAt))) continue;
          const evidence = readRuleActivationConfirmation(review.note);
          if (!evidence) continue;
          if (evidence.draftRevision + 1 !== node.revision || evidence.confirmationDigest !== confirmationDigest) continue;
          const identity = createHash('sha256').update(JSON.stringify([node.id, evidence.draftRevision, evidence.confirmationDigest]), 'utf8').digest('hex');
          if (review.id !== 'rule-confirm:' + identity) continue;
          confirmation = { reviewer: review.reviewer, confirmedAt: review.createdAt, draftRevision: evidence.draftRevision };
          break;
        }
      }
      const recall = d.recall && typeof d.recall === 'object' ? cloneOrNull(d.recall) : null;
      const proposedRecall = d.proposedRecall && typeof d.proposedRecall === 'object' ? cloneOrNull(d.proposedRecall) : null;
      const recallTier = recall && Array.isArray(recall.positions) ? deriveRuleRecallTier(recall.positions) : null;
      const proposedTier = proposedRecall && Array.isArray(proposedRecall.positions) ? deriveRuleRecallTier(proposedRecall.positions) : null;
      const evidenceRows = (evidenceByNode.get(node.id) ?? []).map((row) => ({ id: row.id, sourceId: row.sourceId, stance: row.stance, excerpt: row.excerpt ?? null, independenceKey: row.independenceKey ?? null, actor: row.actor ?? null, createdAt: row.createdAt }));
      const supportCount = new Set(evidenceRows.filter((row) => row.stance === 'supports' && typeof row.independenceKey === 'string' && row.independenceKey.trim().length > 0).map((row) => row.independenceKey.trim())).size;
      const conflictsWith = [...new Set(ruleEdges.filter((edge) => edge.relation === 'conflicts-with' && (edge.fromId === node.id || edge.toId === node.id)).map((edge) => edge.fromId === node.id ? edge.toId : edge.fromId).filter((id) => id !== node.id && !terminalPeer(id)))].sort();
      const duplicatePeer = ruleEdges.find((edge) => edge.relation === 'duplicate-of' && ((edge.fromId === node.id && !terminalPeer(edge.toId)) || (edge.toId === node.id && !terminalPeer(edge.fromId))));
      const duplicateOf = duplicatePeer ? (duplicatePeer.fromId === node.id ? duplicatePeer.toId : duplicatePeer.fromId) : null;
      const first = firstRevision(node);
      let origin = 'legacy';
      if (node.schemaVersion === 2) {
        const actor = typeof first?.actor === 'string' ? first.actor : '';
        const reason = typeof first?.reason === 'string' ? first.reason : '';
        if (actor === 'ui:inbox' || reason === 'ui:rule.capture') origin = 'user-manual';
        else if (actor === 'graph-organize' || reason.startsWith('auto-governor:')) origin = 'auto';
      }
      return { id: node.id, typeId: node.typeId, schemaVersion: node.schemaVersion, state, revision: node.revision, title: titleValue, text: textValue, excerpt: excerptOf(textValue), scope: nullable(d.scope), environment: nullable(d.environment), conditional: d.conditional === true, validFrom: nullable(d.validFrom), validUntil: nullable(d.validUntil), updatedAt: node.updatedAt ?? null, actions: [...(RULE_ACTIONS.get(state) ?? [])], confirmationDigest, confirmation, recall, proposedRecall, recallTier, proposedRecallTier: proposedTier ? (RULE_RECALL_TIER_LABELS[proposedTier] ?? proposedTier) : null, evidence: evidenceRows, supportCount, conflictsWith, duplicateOf, origin, approvalBlockedReasons: state === 'draft' && conflictsWith.length > 0 ? ['unresolved-conflict'] : [] };
    });
    ruleRows.sort((a, b) => (RULE_STATE_RANK.get(a.state) ?? RULE_STATES.length) - (RULE_STATE_RANK.get(b.state) ?? RULE_STATES.length) || String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const filteredRules = c.ruleState === undefined ? ruleRows : ruleRows.filter((rule) => rule.state === c.ruleState);
    const ruleSnapshot = this.#switches.snapshot();
    const ruleCapability = (id) => { const entry = ruleSnapshot.find((candidate) => candidate.id === id); return entry !== undefined && entry.enabled === true; };
    const rules = { total: filteredRules.length, counts: ruleCounts, state: c.ruleState ?? null, items: filteredRules.slice(0, ruleLimit), capabilities: { canActivate: ruleCapability('rule.review'), canRetire: ruleCapability('rule.lifecycle'), canCapture: ruleCapability('rule.capture') && ruleCapability('rule.pack') } };
    return { generatedAt: this.#stamp(), total: sorted.length, items: sorted.slice(0, limit), experience: { total: orderedExperiences.length, items: orderedExperiences.slice(0, limit), sources }, rules };
  }

  skillManager(options = {}) {
    const c = validateOptions(options, ['limit', 'nodeId', 'staleDays']); const limit = limitOf(c, 200, 500); const thresholdDays = staleDaysOf(c); const now = this.#now();
    if (c.nodeId !== undefined && !text(c.nodeId)) throw new ViewApiError('VIEW_INVALID', 'nodeId must be a non-empty string');
    const nodes = this.#nodes().filter((node) => node.typeId === 'skill.entry' && node.schemaVersion === 1);
    let detail = null;
    if (c.nodeId !== undefined) {
      const node = nodes.find((entry) => entry.id === c.nodeId);
      if (!node) throw new ViewApiError('VIEW_NOT_FOUND', 'skill not found: ' + c.nodeId);
      const d = node.data ?? {};
      const age = skillAgeOf(node, thresholdDays, now);
      let history = []; let reviews = [];
      try { history = typeof this.#graph.listRevisions === 'function' ? this.#graph.listRevisions(node.id).map((rev) => ({ revision: rev.revision, state: rev.state, revHash: rev.data?.revHash ?? null, actor: rev.actor ?? null, reason: rev.reason ?? null, createdAt: rev.createdAt ?? null })) : []; } catch {}
      try { reviews = typeof this.#governance.listReviews === 'function' ? this.#governance.listReviews({ nodeId: node.id }).map((row) => ({ id: row.id, decision: row.decision, reviewer: row.reviewer ?? null, note: row.note ?? null, createdAt: row.createdAt ?? null })) : []; } catch {}
      detail = { id: node.id, name: d.name ?? null, description: d.description ?? '', whenToUse: d.whenToUse ?? null, tags: Array.isArray(d.tags) ? [...d.tags] : [], disableModelInvocation: typeof d.disableModelInvocation === 'boolean' ? d.disableModelInvocation : null, userInvocable: typeof d.userInvocable === 'boolean' ? d.userInvocable : null, state: node.state, revision: node.revision, revHash: d.revHash ?? null, files: skillFilesOf(node), updatedAt: node.updatedAt ?? null, actions: [...(SKILL_ACTIONS.get(node.state) ?? [])], history, reviews, ageDays: age.ageDays, staleAdvice: age.staleAdvice };
    }
    const items = nodes.map((node) => { const age = skillAgeOf(node, thresholdDays, now); return { id: node.id, name: node.data?.name ?? null, description: node.data?.description ?? '', state: node.state, revision: node.revision, tags: [...(node.data?.tags ?? [])], revHash: node.data?.revHash ?? null, files: skillFilesOf(node), updatedAt: node.updatedAt, actions: [...(SKILL_ACTIONS.get(node.state) ?? [])], ageDays: age.ageDays, staleAdvice: age.staleAdvice }; });
    items.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { generatedAt: new Date(now).toISOString(), total: items.length, items: items.slice(0, limit), ...(c.nodeId !== undefined ? { detail } : {}) };
  }

  runtimeTrace(options = {}) {
    const c = validateOptions(options, ['limit']); const limit = limitOf(c, 50, 200);
    const allRuns = this.#governance.listRuns({});
    const runs = [...allRuns].sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, limit);
    const allOutbox = this.#graph.listOutbox({});
    const outbox = allOutbox.slice(Math.max(0, allOutbox.length - limit)).reverse().map((row) => ({ id: row.id, eventType: row.eventType, subjectId: row.subjectId, revision: row.revision, payload: row.payload, createdAt: row.createdAt, processedAt: row.processedAt ?? null }));
    return { generatedAt: this.#stamp(), runs, outbox, totals: { runs: allRuns.length, outbox: allOutbox.length, pendingOutbox: allOutbox.filter((row) => row.processedAt === null || row.processedAt === undefined).length } };
  }

  controls(options = {}) {
    validateOptions(options, []);
    const switches = this.#switches.snapshot().map((entry) => ({ id: entry.id, title: entry.title, owner: entry.owner, ...(entry.group !== undefined ? { group: entry.group } : {}), default: entry.default, enabled: entry.enabled, override: entry.override, dependsOn: entry.dependsOn, effect: entry.effect && typeof entry.effect === 'object' ? { frontend: entry.effect.frontend, backend: entry.effect.backend } : null }));
    return { generatedAt: this.#stamp(), switches, enabled: switches.filter((entry) => entry.enabled).length, disabled: switches.filter((entry) => !entry.enabled).length };
  }

  home(options = {}) {
    validateOptions(options, []);
    const nodes = this.#nodes();
    const switches = this.#switches.snapshot();
    const failedRuns = this.#governance.listRuns({ status: 'failed' });
    const evidence = typeof this.#governance.listEvidence === 'function' ? this.#governance.listEvidence({}) : [];
    const feedback = typeof this.#governance.listFeedback === 'function' ? this.#governance.listFeedback({}) : [];
    let backgroundJobs = this.#backgroundJobs;
    if (typeof backgroundJobs === 'function') { try { backgroundJobs = backgroundJobs(); } catch { backgroundJobs = null; } }
    const now = this.#now();
    return buildHomeView({ nodes, switches, failedRuns, evidence, feedback, backgroundJobs, now });
  }

  getView(name, options = {}) {
    const names = { overview: 'overview', starMap: 'starMap', knowledgeTree: 'knowledgeTree', inbox: 'inbox', skillManager: 'skillManager', runtimeTrace: 'runtimeTrace', controls: 'controls', home: 'home', experienceMetrics: 'experienceMetrics', experienceObservations: 'experienceObservations' };
    if (!text(name) || !Object.prototype.hasOwnProperty.call(names, name)) throw new ViewApiError('VIEW_UNKNOWN', 'unknown view: ' + String(name));
    return this[names[name]](options);
  }
  #experienceMetrics(options = undefined) {
    try {
      return buildExperienceMetricsView({ graph: this.#graph, governance: this.#governance, switches: this.#switches, experiencePack: this.#experiencePack, telemetry: this.#experienceTelemetry, now: this.#now, options });
    } catch (error) { throw new ViewApiError('VIEW_INVALID', error && error.message ? error.message : 'invalid experience metrics options'); }
  }
  #experienceObservations(options = undefined) {
    try {
      return buildExperienceObservationView({ graph: this.#graph, governance: this.#governance, switches: this.#switches, experiencePack: this.#experiencePack, telemetry: this.#experienceTelemetry, now: this.#now, options });
    } catch (error) { throw new ViewApiError('VIEW_INVALID', error && error.message ? error.message : 'invalid experience observation options'); }
  }
}
