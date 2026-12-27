// M7.2c3 read-only experience effectiveness metrics and trial observation DTOs.
// Pure composition from graph/governance/telemetry; never writes, never includes bodies, never calls an LLM.
export const EXPERIENCE_METRICS_VERSION = 'experience-metrics-v1';
export const EXPERIENCE_OBSERVATION_VERSION = 'experience-observation-v1';
export const EXPERIENCE_METRICS_MIN_SAMPLES = 5;
export const EXPERIENCE_METRICS_POLICIES = Object.freeze({ observer: 'experience-outcome-observer-v1', distill: 'experience-distill-v1', growth: 'experience-growth-v1', metrics: 'experience-metrics-v1' });
export const EXPERIENCE_TRIAL_LABEL = '待验证经验（观察试用，未生效）';
export const EXPERIENCE_TRIAL_NOTICE = 'Unverified experience candidates under observation (trial only; not active, not yet verified):';
export const EXPERIENCE_TRIAL_LIMITS = Object.freeze({ maxRefs: 1, maxChars: 240, maxCardsPerEpoch: 2 });
export const EXPERIENCE_SUPERVISION_EXITS = Object.freeze([
  Object.freeze({ action: 'experience.weaken', label: 'Weaken experience (supervision)', kind: 'supervision' }),
  Object.freeze({ action: 'experience.retire', label: 'Retire experience (supervision)', kind: 'supervision' }),
  Object.freeze({ action: 'experience.supersede', label: 'Supersede experience (supervision)', kind: 'supervision' }),
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function resolve(value) {
  if (typeof value === 'function') { try { return value(); } catch { return undefined; } }
  return value;
}
function switchEnabled(switches, id) {
  if (!switches) return false;
  try {
    if (typeof switches.isEnabled === 'function') return switches.isEnabled(id) === true;
    if (typeof switches.snapshot === 'function') {
      const found = switches.snapshot().find((entry) => entry && entry.id === id);
      return Boolean(found && found.enabled === true);
    }
  } catch { return false; }
  return false;
}
function validateCommonOptions(options, allowed) {
  if (options === undefined) return {};
  if (!isPlainObject(options)) throw new TypeError('experience view options must be a plain object');
  for (const key of Object.keys(options)) if (!allowed.includes(key)) throw new TypeError('unknown experience view option: ' + key);
  if (options.lessonId !== undefined && !text(options.lessonId)) throw new TypeError('lessonId must be a non-empty string');
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) throw new TypeError('limit must be a positive safe integer');
  if (options.includeEmpty !== undefined && typeof options.includeEmpty !== 'boolean') throw new TypeError('includeEmpty must be boolean');
  return options;
}
export function validateExperienceMetricsOptions(options) { return validateCommonOptions(options, ['lessonId', 'limit', 'includeEmpty']); }
export function validateExperienceObservationOptions(options) { return validateCommonOptions(options, ['lessonId', 'limit']); }
function titleOf(node) {
  if (node && node.data && text(node.data.title)) return node.data.title;
  if (node && node.data && typeof node.data.text === 'string') { const first = node.data.text.split(/\r?\n/u)[0].trim(); return first.length > 80 ? first.slice(0, 80) + '…' : first; }
  return node.id;
}
function resolvedContradiction(row) { return !row || row.resolved === true || row.resolution === 'resolved' || row.status === 'resolved' || row.status === 'withdrawn' || typeof row.resolvedAt === 'string'; }
function readRows(source, method) {
  try { if (source && typeof source[method] === 'function') { const rows = source[method]({}); return Array.isArray(rows) ? rows : []; } } catch { return []; }
  return [];
}
function telemetryBlock(switches, telemetry) {
  const enabled = switchEnabled(switches, 'experience.telemetry');
  if (!enabled) return { enabled: false, disabled: true, reason: 'experience.telemetry', events: [] };
  const ledger = resolve(telemetry);
  if (!ledger || typeof ledger.listEvents !== 'function') return { enabled: false, disabled: true, reason: 'experience.telemetry.unavailable', events: [] };
  try {
    const listed = ledger.listEvents({});
    if (!listed || listed.disabled === true) return { enabled: false, disabled: true, reason: (listed && listed.reason) || 'experience.telemetry', events: [] };
    return { enabled: true, disabled: false, reason: null, events: Array.isArray(listed.events) ? listed.events : [] };
  } catch { return { enabled: false, disabled: true, reason: 'experience.telemetry.unavailable', events: [] }; }
}
function rateOrNull(numerator, denominator, minSamples) {
  if (!(denominator >= minSamples) || denominator <= 0) return null;
  return numerator / denominator;
}
function emptyTelemetryCounts() {
  return { recalled: 0, opened: 0, read: 0, used: 0, outcomeObserved: 0, sessionEnded: 0, uniqueRecalledSessions: 0, uniqueUsedSessions: 0 };
}
function summarizeLessonTelemetry(events, stage) {
  const counts = emptyTelemetryCounts();
  const recalledSessions = new Set(); const usedSessions = new Set();
  for (const event of events) {
    if (!event || event.lessonId === undefined) continue;
    if (stage !== null && event.stage !== stage) continue;
    if (event.event === 'recalled') { counts.recalled += 1; if (text(event.sessionId)) recalledSessions.add(event.sessionId); }
    else if (event.event === 'opened') counts.opened += 1;
    else if (event.event === 'read') counts.read += 1;
    else if (event.event === 'used') { counts.used += 1; if (text(event.sessionId)) usedSessions.add(event.sessionId); }
    else if (event.event === 'outcome_observed') counts.outcomeObserved += 1;
    else if (event.event === 'session_ended') counts.sessionEnded += 1;
  }
  counts.uniqueRecalledSessions = recalledSessions.size; counts.uniqueUsedSessions = usedSessions.size;
  return counts;
}
function bucketRates(bucket, minSamples) {
  const recalled = bucket.telemetry.uniqueRecalledSessions;
  const used = bucket.telemetry.uniqueUsedSessions;
  const outcomes = bucket.feedback.helped + bucket.feedback.hurt;
  const openRate = rateOrNull(bucket.telemetry.opened, recalled, minSamples);
  const readRate = rateOrNull(bucket.telemetry.read, recalled, minSamples);
  const useRate = rateOrNull(bucket.telemetry.used, recalled, minSamples);
  const outcomeRate = rateOrNull(bucket.telemetry.outcomeObserved, used, minSamples);
  const helpedRate = rateOrNull(bucket.feedback.helped, outcomes, minSamples);
  const hurtRate = rateOrNull(bucket.feedback.hurt, outcomes, minSamples);
  const any = [openRate, readRate, useRate, outcomeRate, helpedRate, hurtRate].some((value) => value !== null);
  return { openRate, readRate, useRate, outcomeRate, helpedRate, hurtRate, status: any ? 'ok' : 'insufficient-sample' };
}
function emptyBucket() {
  return { lessons: 0, stateCounts: {}, telemetry: emptyTelemetryCounts(), feedback: { helped: 0, hurt: 0, neutral: 0 }, rates: { openRate: null, readRate: null, useRate: null, outcomeRate: null, helpedRate: null, hurtRate: null, status: 'insufficient-sample' } };
}

export function buildExperienceMetricsView(input) {
  if (!isPlainObject(input)) throw new TypeError('experience metrics input must be an object');
  const options = validateExperienceMetricsOptions(input.options);
  const minSamples = EXPERIENCE_METRICS_MIN_SAMPLES;
  const graph = input.graph; if (!graph || typeof graph.listNodes !== 'function') throw new TypeError('experience metrics need graph');
  const switches = input.switches ?? null; const governance = input.governance ?? null; const now = typeof input.now === 'function' ? input.now() : Date.now();
  const tBlock = telemetryBlock(switches, input.telemetry);
  const allNodes = graph.listNodes({});
  const allExperience = (Array.isArray(allNodes) ? allNodes : []).filter((node) => node && node.typeId === 'experience.lesson' && node.schemaVersion === 1);
  const evidenceRows = readRows(governance, 'listEvidence'); const feedbackRows = readRows(governance, 'listFeedback'); const reviewRows = readRows(governance, 'listReviews');
  const evidenceByNode = new Map(); for (const row of evidenceRows) { if (!row || !text(row.nodeId)) continue; if (!evidenceByNode.has(row.nodeId)) evidenceByNode.set(row.nodeId, []); evidenceByNode.get(row.nodeId).push(row); }
  const feedbackByNode = new Map(); for (const row of feedbackRows) { if (!row || !text(row.nodeId)) continue; if (!feedbackByNode.has(row.nodeId)) feedbackByNode.set(row.nodeId, []); feedbackByNode.get(row.nodeId).push(row); }
  const reviewsByNode = new Map(); for (const row of reviewRows) { if (!row || !text(row.nodeId)) continue; if (!reviewsByNode.has(row.nodeId)) reviewsByNode.set(row.nodeId, []); reviewsByNode.get(row.nodeId).push(row); }
  let selected = [...allExperience].sort((a, b) => a.id < b.id ? -1 : (a.id > b.id ? 1 : 0));
  if (options.lessonId !== undefined) selected = selected.filter((node) => node.id === options.lessonId);
  const activeSummary = emptyBucket(); const trialSummary = emptyBucket();
  const lessons = [];
  for (const node of selected) {
    const stage = node.state === 'active' ? 'active' : (node.state === 'candidate' ? 'trial' : null);
    const evidence = evidenceByNode.get(node.id) ?? []; const feedback = feedbackByNode.get(node.id) ?? []; const reviews = reviewsByNode.get(node.id) ?? [];
    const supportKeys = new Set(); let unresolvedContradictions = 0;
    for (const row of evidence) {
      if (!row || typeof row !== 'object') continue;
      if (row.stance === 'contradicts') { if (!resolvedContradiction(row)) unresolvedContradictions += 1; continue; }
      if (row.stance !== undefined && row.stance !== 'supports') continue;
      const key = row.independenceKey ?? row.sourceId ?? row.source_id; if (text(key)) supportKeys.add(key);
    }
    const fb = { helped: 0, hurt: 0, neutral: 0 };
    for (const row of feedback) { if (row && row.outcome === 'helped') fb.helped += 1; else if (row && row.outcome === 'hurt') fb.hurt += 1; else if (row && row.outcome === 'neutral') fb.neutral += 1; }
    const events = tBlock.enabled ? tBlock.events.filter((event) => event && event.lessonId === node.id) : [];
    const telemetryCounts = tBlock.enabled ? summarizeLessonTelemetry(events, stage) : null;
    const growthReviews = reviews.filter((review) => review && typeof review.reviewer === 'string' && review.reviewer.startsWith('experience-growth:') && review.decision === 'approve');
    const firstEvidenceAt = evidence.map((row) => row && row.createdAt).filter((value) => typeof value === 'string').sort()[0] ?? null;
    const promotedAt = growthReviews.map((review) => review.createdAt).filter((value) => typeof value === 'string').sort()[0] ?? null;
    const hasEvidence = evidence.length > 0; const hasOutcome = fb.helped + fb.hurt > 0;
    const bucket = stage === 'active' ? activeSummary : (stage === 'trial' ? trialSummary : null);
    if (bucket) {
      bucket.lessons += 1; bucket.stateCounts[node.state] = (bucket.stateCounts[node.state] ?? 0) + 1;
      bucket.feedback.helped += fb.helped; bucket.feedback.hurt += fb.hurt; bucket.feedback.neutral += fb.neutral;
      if (telemetryCounts) for (const key of Object.keys(bucket.telemetry)) bucket.telemetry[key] += telemetryCounts[key];
    }
    if (options.includeEmpty === false && !hasEvidence && !hasOutcome && !(telemetryCounts && telemetryCounts.recalled > 0)) continue;
    const ratesBase = { telemetry: telemetryCounts ?? emptyTelemetryCounts(), feedback: fb };
    const rates = tBlock.enabled ? bucketRates(ratesBase, minSamples) : { openRate: null, readRate: null, useRate: null, outcomeRate: null, helpedRate: null, hurtRate: null, status: 'telemetry-disabled' };
    lessons.push({
      lessonId: node.id, title: titleOf(node), state: node.state, authoritative: node.state === 'active', stage,
      scope: typeof node.data.scope === 'string' ? node.data.scope : null, theme: typeof node.data.theme === 'string' ? node.data.theme : null,
      evidence: { supportsIndependent: supportKeys.size, contradictsUnresolved: unresolvedContradictions, hasRealOutcome: hasOutcome },
      feedback: fb,
      funnel: { autoEvidence: supportKeys.size, autoVerified: growthReviews.length > 0, autoActive: node.state === 'active' || node.state === 'weakened', firstEvidenceAt, promotedAt },
      telemetry: telemetryCounts ?? { recalled: null, opened: null, read: null, used: null, outcomeObserved: null, sessionEnded: null, uniqueRecalledSessions: null, uniqueUsedSessions: null },
      rates,
      unknown: { used: null, outcome: null, excludedFromRates: true, note: 'unknown-and-neutral-are-not-inferred' },
      dataHealth: { hasEvidence, hasOutcome, hasContradiction: unresolvedContradictions > 0, telemetryObserved: Boolean(telemetryCounts && telemetryCounts.recalled > 0), telemetryEnabled: tBlock.enabled },
    });
  }
  activeSummary.rates = bucketRates(activeSummary, minSamples); trialSummary.rates = bucketRates(trialSummary, minSamples);
  if (!tBlock.enabled) { activeSummary.rates = { openRate: null, readRate: null, useRate: null, outcomeRate: null, helpedRate: null, hurtRate: null, status: 'telemetry-disabled' }; trialSummary.rates = { ...activeSummary.rates }; }
  const limited = options.limit === undefined ? lessons : lessons.slice(0, options.limit);
  return deepFreeze({
    version: EXPERIENCE_METRICS_VERSION, generatedAt: new Date(now).toISOString(), readOnly: true,
    telemetry: { enabled: tBlock.enabled, disabled: tBlock.disabled, reason: tBlock.reason },
    switches: { telemetry: switchEnabled(switches, 'experience.telemetry'), trial: switchEnabled(switches, 'experience.trial'), growth: switchEnabled(switches, 'experience.growth') },
    policies: { ...EXPERIENCE_METRICS_POLICIES }, samplePolicy: { minExposureSamples: minSamples },
    summary: { active: activeSummary, trial: trialSummary, totalLessons: allExperience.length, returnedLessons: limited.length },
    lessons: limited,
    trial: { enabled: switchEnabled(switches, 'experience.trial'), disabled: !switchEnabled(switches, 'experience.trial'), reason: switchEnabled(switches, 'experience.trial') ? null : 'experience.trial', stage: 'trial', authoritative: false },
    unknown: { excludedFromRates: true, note: 'unknown and neutral never count as helped or hurt' },
    dataHealth: { telemetry: tBlock.enabled ? 'enabled' : 'disabled', governanceReadable: Array.isArray(evidenceRows) && Array.isArray(feedbackRows), empty: limited.length === 0 },
  });
}

export function buildExperienceObservationView(input) {
  if (!isPlainObject(input)) throw new TypeError('experience observation input must be an object');
  const options = validateExperienceObservationOptions(input.options);
  const graph = input.graph; if (!graph || typeof graph.listNodes !== 'function') throw new TypeError('experience observation need graph');
  const switches = input.switches ?? null; const governance = input.governance ?? null; const now = typeof input.now === 'function' ? input.now() : Date.now();
  const trialEnabled = switchEnabled(switches, 'experience.trial'); const growthEnabled = switchEnabled(switches, 'experience.growth');
  const tBlock = telemetryBlock(switches, input.telemetry);
  const allNodes = graph.listNodes({});
  let candidates = (Array.isArray(allNodes) ? allNodes : []).filter((node) => node && node.typeId === 'experience.lesson' && node.schemaVersion === 1 && node.state === 'candidate');
  if (options.lessonId !== undefined) candidates = candidates.filter((node) => node.id === options.lessonId);
  candidates = candidates.sort((a, b) => a.id < b.id ? -1 : (a.id > b.id ? 1 : 0));
  if (options.limit !== undefined) candidates = candidates.slice(0, options.limit);
  const evidenceRows = readRows(governance, 'listEvidence'); const feedbackRows = readRows(governance, 'listFeedback');
  const items = trialEnabled ? candidates.map((node) => {
    const evidence = evidenceRows.filter((row) => row && row.nodeId === node.id); const feedback = feedbackRows.filter((row) => row && row.nodeId === node.id);
    const supportKeys = new Set(); let unresolvedContradictions = 0;
    for (const row of evidence) {
      if (row.stance === 'contradicts') { if (!resolvedContradiction(row)) unresolvedContradictions += 1; continue; }
      if (row.stance !== undefined && row.stance !== 'supports') continue;
      const key = row.independenceKey ?? row.sourceId; if (text(key)) supportKeys.add(key);
    }
    let helped = 0; let hurt = 0; for (const row of feedback) { if (row && row.outcome === 'helped') helped += 1; else if (row && row.outcome === 'hurt') hurt += 1; }
    const blockers = [];
    if (supportKeys.size < 1) blockers.push('missing-independent-support');
    if (supportKeys.size < 2) blockers.push('insufficient-independent-supports');
    if (helped + hurt < 1) blockers.push('insufficient-real-outcomes');
    if (unresolvedContradictions > 0) blockers.push('unresolved-contradictions');
    if (!(node.data && text(node.data.scope))) blockers.push('missing-scope');
    if (!(node.data && Array.isArray(node.data.conditions) && node.data.conditions.length > 0)) blockers.push('missing-conditions');
    const telemetryCounts = tBlock.enabled ? summarizeLessonTelemetry(tBlock.events.filter((event) => event && event.lessonId === node.id), 'trial') : null;
    return {
      lessonId: node.id, title: titleOf(node), state: 'candidate', revision: node.revision, stage: 'trial', authoritative: false, effective: false,
      label: EXPERIENCE_TRIAL_LABEL, notice: EXPERIENCE_TRIAL_NOTICE,
      telemetry: tBlock.enabled ? { stage: 'trial', recalled: telemetryCounts.recalled, opened: telemetryCounts.opened, read: telemetryCounts.read, used: telemetryCounts.used, outcomeObserved: telemetryCounts.outcomeObserved } : { stage: 'trial', disabled: true, reason: tBlock.reason, recalled: null, opened: null, read: null, used: null, outcomeObserved: null },
      supports: supportKeys.size, contradictionsUnresolved: unresolvedContradictions, blockers,
      exits: EXPERIENCE_SUPERVISION_EXITS.map((entry) => ({ ...entry })), approvalRequired: false,
    };
  }) : [];
  return deepFreeze({
    version: EXPERIENCE_OBSERVATION_VERSION, generatedAt: new Date(now).toISOString(), readOnly: true, source: 'view-api',
    trial: { enabled: trialEnabled, disabled: !trialEnabled, reason: trialEnabled ? null : 'experience.trial', stage: 'trial', authoritative: false, effective: false, label: EXPERIENCE_TRIAL_LABEL, notice: EXPERIENCE_TRIAL_NOTICE, limits: { ...EXPERIENCE_TRIAL_LIMITS } },
    growth: { enabled: growthEnabled, disabled: !growthEnabled, reason: growthEnabled ? null : 'experience.growth' },
    telemetry: { enabled: tBlock.enabled, disabled: tBlock.disabled, reason: tBlock.reason },
    items,
    exits: EXPERIENCE_SUPERVISION_EXITS.map((entry) => ({ ...entry })),
    approvalRequired: false,
  });
}
